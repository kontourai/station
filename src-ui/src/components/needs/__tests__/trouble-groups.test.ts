import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { expect, test } from 'vitest';
import type { InboxUpdate } from '../../notifications/inbox-updates';
import { groupTrouble } from '../trouble-groups';

const row = (id: string, restart?: string): InboxUpdate => ({
  kind: 'attention',
  id,
  item: {
    id,
    kind: restart ? 'needs_input' : 'session-failed',
    title: id,
    ...(restart ? { restart, interrupted: { conversationId: id } } : {}),
  } as AttentionItem,
});

const shape = (rows: InboxUpdate[]) =>
  groupTrouble(rows).map((group) =>
    group.kind === 'one' ? group.row.id : group.rows.map(({ id }) => id),
  );

test('chats of one restart are one row, where the first of them stood', () => {
  expect(shape([row('b', 'r'), row('broken'), row('a', 'r')])).toEqual([
    ['b', 'a'],
    'broken',
  ]);
});

test('a chat that is alone in its restart stands for itself', () => {
  expect(shape([row('b', 'r'), row('a', 'later')])).toEqual(['b', 'a']);
});

test('two restarts are never one group', () => {
  expect(
    shape([
      row('late2', 'late'),
      row('early2', 'early'),
      row('late1', 'late'),
      row('early1', 'early'),
    ]),
  ).toEqual([
    ['late2', 'late1'],
    ['early2', 'early1'],
  ]);
});

test('failures stay apart: each has a reason of its own', () => {
  expect(shape([row('x'), row('y')])).toEqual(['x', 'y']);
});

test('a group keeps its key while its entries change order', () => {
  const rows = [row('a', 'r'), row('b', 'r')];
  const key = (list: InboxUpdate[]) => groupTrouble(list)[0]?.key;
  expect(key(rows)).toBe(key([...rows].reverse()));
});
