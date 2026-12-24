import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import { expect, test } from 'vitest';
import { finishedChats } from '../finished-chats';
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
