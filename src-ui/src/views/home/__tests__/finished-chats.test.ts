import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import { expect, test } from 'vitest';
import { finishedChats, finishedRoom } from '../finished-chats';
import type { HomeLaneItem } from '../home-lane-model';
import { buildWorkFacts } from '../work-facts';

const chat = (id: string) =>
  ({
    id,
    stableId: id,
    kind: 'orchestration',
    title: id,
    updatedAt: 1,
    lifecycleLabel: 'Ready',
    unread: true,
  }) as HomeLaneItem;

test('a chat that failed or that a person stopped is not listed as finished', () => {
  const items = [
    chat('done'),
    { ...chat('broke'), lifecycleLabel: 'Failed' as const },
    { ...chat('stopped'), lifecycleLabel: 'Stopped' as const },
  ];
  const lanes = { idle: [], recentlyFinished: items, settled: [] };
  expect(finishedChats(lanes).map(({ id }) => id)).toEqual(['done']);
});

test("an automation's own chat is not listed as finished, by the inventory's word", () => {
  const items = [chat('mine'), chat('nightly')];
  const inventoryById = new Map([
    ['mine', { id: 'mine' }],
    ['nightly', { id: 'nightly', automation: { name: 'nightly' } }],
  ]) as unknown as ReadonlyMap<string, ConversationListItem>;
  const workFacts = buildWorkFacts({
    items,
    sessions: [],
    tasks: [],
    inventoryById,
  });
  const lanes = { idle: items, recentlyFinished: [], settled: [] };
  expect(finishedChats(lanes, workFacts).map(({ id }) => id)).toEqual(['mine']);
});

test('room is kept for what may have finished, from what is known early', () => {
  const lanes = (...at: number[]) => ({
    idle: at.map((updatedAt) => ({ ...chat(`c${updatedAt}`), updatedAt })),
    recentlyFinished: [],
    settled: [],
  });
  const never = { finished: 0, seenAt: 0 };
  // A first visit: a chat may be news, and without one there is no part.
  expect(finishedRoom(never, lanes())).toBe(0);
  expect(finishedRoom(never, lanes(5, 6, 7))).toBe(1);
  // Later: those of last time, and what has ended since.
  expect(finishedRoom({ finished: 0, seenAt: 10 }, lanes(5, 6))).toBe(0);
  expect(finishedRoom({ finished: 1, seenAt: 10 }, lanes(5, 12))).toBe(2);
  expect(finishedRoom({ finished: 3, seenAt: 10 }, lanes(11, 12))).toBe(5);
});
