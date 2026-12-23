import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { expect, test } from 'vitest';
import type { InboxUpdate } from '../../notifications/inbox-updates';
import { groupTrouble } from '../trouble-groups';

const START = Date.parse('2026-12-23T10:00:00.000Z');

const row = (
  id: string,
  secondsAfterStart: number,
  kind: 'cut-off' | 'failed' = 'cut-off',
): InboxUpdate => ({
  kind: 'attention',
  id,
  item: {
    id,
    kind: kind === 'failed' ? 'session-failed' : 'needs_input',
    title: id,
    updatedAt: new Date(START + secondsAfterStart * 1_000).toISOString(),
    ...(kind === 'cut-off' ? { interrupted: { conversationId: id } } : {}),
  } as AttentionItem,
});

const shape = (rows: InboxUpdate[]) =>
  groupTrouble(rows).map((group) =>
    group.kind === 'one' ? group.row.id : group.rows.map(({ id }) => id),
  );

test('chats one restart cut off are one row, where the first of them stood', () => {
  expect(
    shape([
      row('b', 40),
      row('broken', 30, 'failed'),
      row('a', 0),
      row('c', 100),
    ]),
  ).toEqual([['b', 'a', 'c'], 'broken']);
});

test('two restarts stay two groups', () => {
  expect(
    shape([row('late2', 3_610), row('late1', 3_600), row('b', 5), row('a', 0)]),
  ).toEqual([
    ['late2', 'late1'],
    ['b', 'a'],
  ]);
});

test('a chat cut off alone, and failures at the same moment, stay apart', () => {
  expect(
    shape([row('alone', 0), row('x', 1, 'failed'), row('y', 1, 'failed')]),
  ).toEqual(['alone', 'x', 'y']);
});

test('a group keeps its key while its entries change order', () => {
  const key = (rows: InboxUpdate[]) => groupTrouble(rows)[0]?.key;
  expect(key([row('a', 0), row('b', 1)])).toBe(key([row('b', 1), row('a', 0)]));
});
