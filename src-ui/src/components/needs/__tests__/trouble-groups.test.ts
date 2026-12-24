import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { expect, test } from 'vitest';
import type { InboxUpdate } from '../../notifications/inbox-updates';
import { groupTrouble } from '../trouble-groups';

const START = Date.parse('2026-12-23T10:00:00.000Z');

const row = (
  id: string,
  secondsAfterStart: number,
  kind: 'interrupted' | 'failed' = 'interrupted',
): InboxUpdate => ({
  kind: 'attention',
  id,
  item: {
    id,
    kind: kind === 'failed' ? 'session-failed' : 'needs_input',
    title: id,
    updatedAt: new Date(START + secondsAfterStart * 1_000).toISOString(),
    ...(kind === 'interrupted' ? { interrupted: { conversationId: id } } : {}),
  } as AttentionItem,
});

const shape = (rows: InboxUpdate[]) =>
  groupTrouble(rows).map((group) =>
    group.kind === 'one' ? group.row.id : group.rows.map(({ id }) => id),
  );

test('more than three chats one restart interrupted are one row, where the first of them stood', () => {
  expect(
    shape([
      row('b', 40),
      row('broken', 30, 'failed'),
      row('a', 0),
      row('c', 100),
      row('d', 110),
    ]),
  ).toEqual([['b', 'a', 'c', 'd'], 'broken']);
});

test('up to three stand for themselves', () => {
  expect(shape([row('b', 40), row('a', 0), row('c', 100)])).toEqual([
    'b',
    'a',
    'c',
  ]);
});

test('two restarts are never one group', () => {
  const four = (name: string, at: number) =>
    [3, 2, 1, 0].map((n) => row(`${name}${n}`, at + n));
  expect(shape([...four('late', 3_600), ...four('early', 0)])).toEqual([
    ['late3', 'late2', 'late1', 'late0'],
    ['early3', 'early2', 'early1', 'early0'],
  ]);
  // Four in all, but only two from each restart.
  expect(
    shape([row('late2', 3_610), row('late1', 3_600), row('b', 5), row('a', 0)]),
  ).toEqual(['late2', 'late1', 'b', 'a']);
});

test('failures at the same moment stay apart: each has a reason of its own', () => {
  expect(
    shape([
      row('w', 1, 'failed'),
      row('x', 1, 'failed'),
      row('y', 1, 'failed'),
      row('z', 1, 'failed'),
    ]),
  ).toEqual(['w', 'x', 'y', 'z']);
});

test('a group keeps its key while its entries change order', () => {
  const rows = ['a', 'b', 'c', 'd'].map((id, at) => row(id, at));
  const key = (list: InboxUpdate[]) => groupTrouble(list)[0]?.key;
  expect(key(rows)).toBe(key([...rows].reverse()));
});
