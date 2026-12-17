import type { KitRecord } from '@kontourai/station-contracts/knowledge-store';
import { expect, test } from 'vitest';
import {
  matchRootRecords,
  rankMatches,
  recallQuery,
} from '../recall-ranking.js';

function rankedPassages(query: string, bodies: string[]) {
  const records = bodies.map(
    (body, index): KitRecord => ({
      id: `record-${index}`,
      type: 'raw',
      title: `Note ${index}`,
      category: 'notes',
      body,
      provenance: { agent: 'writer' },
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }),
  );
  const plan = recallQuery(query);
  return rankMatches(
    matchRootRecords('r', records, plan),
    plan,
    records.length,
    bodies.join('').length,
  )
    .sort((a, b) => b.hit.score - a.hit.score)
    .map(({ hit }) => hit.excerpt);
}

test('a noun finds its corresponding action without matching arbitrary prefixes or numbered names', () => {
  const procedure = 'Escalate the refund to finance.';
  expect(
    rankedPassages('How does the refund escalation work?', [
      'Refunds normally arrive within a week.',
      'Ask for a refund at the escalator.',
      'The refund queue is called Escalate2.',
      procedure,
    ]),
  ).toEqual([procedure]);
});

test('a distinctive subject can outweigh several routine words in a longer search', () => {
  const subject = 'Snowflake changes.';
  expect(
    rankedPassages('logs rotation audit snowflake', [
      'Logs audit rotation.',
      subject,
      'Audit rotation.',
      'Audit logs.',
      'Logs rotation.',
    ])[0],
  ).toBe(subject);
});

test('a descriptive sentence can find a differently worded quantity while lookups and references stay strict', () => {
  const note =
    'One in a thousand users reported connectivity issues. See OPS-150 and #150.';
  const search = (query: string) => rankedPassages(query, [note]);
  expect(search('1/1000 users reported connectivity issues.')).toEqual([note]);
  expect(search('Which 1/1000 users reported connectivity issues?')).toEqual(
    [],
  );
  expect(search('connectivity issues 15.')).toEqual([]);
  expect(search('users reported connectivity issues #15.')).toEqual([]);
  expect(search('users reported connectivity issues OPS-15.')).toEqual([]);
});

test('questions distinguish answer values from references, unrelated measurements and other subjects', () => {
  const missing = 'ZZ-221 is awaiting approval for version review.';
  for (const query of [
    'Which version of ZZ-221 is supported?',
    'How many seats does ZZ-221 have?',
    'What date was ZZ-221 approved?',
  ])
    expect(rankedPassages(query, [missing])).toEqual([]);
  expect(
    rankedPassages('What date was ZZ-221 approved?', [
      'ZZ-221 needs v3.5.7 and costs 12.50 euros.',
    ]),
  ).toEqual([]);
  expect(
    rankedPassages('How many visitors were at the concert?', [
      'The concert lasted 25 minutes. Visitors queued outside.',
    ]),
  ).toEqual([]);
  expect(
    rankedPassages('What is the Station release schedule?', [
      'The state release schedule is weekly.',
    ]),
  ).toEqual([]);
  expect(
    rankedPassages('server incident report number 16.', [
      'Server incident report number 18.',
    ]),
  ).toEqual([]);
});

test.each([
  ['What time zone does the server use?', 'Our server time zone is UTC.'],
  ['What version control do we use?', 'Git for version control.'],
  ['How long is the walking trail?', 'The walking trail is three miles.'],
  ['What date was ZZ-221 approved?', 'ZZ-221 was approved on 2026-01-15.'],
  ['Which version of ZZ-221 is supported?', 'ZZ-221 supports version 3.1.'],
  ['How many seats does ZZ-221 have?', 'ZZ-221 has twenty seats.'],
  ['How much does the ferry cost?', 'The ferry is free.'],
  [
    'What is the Station release schedule?',
    'The Station release schedule is weekly.',
  ],
])('retains a supported answer for %s', (query, answer) => {
  expect(rankedPassages(query, [answer])).toEqual([answer]);
});
