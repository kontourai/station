import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { expect, test } from 'vitest';
import { withoutChatsAskedElsewhere } from '../views/home/asked-elsewhere';
import type { HomeWorkItem } from '../views/home/home-view-model';
import type { WorkFacts } from '../views/home/work-facts';
import { buildWorkFacts } from '../views/home/work-facts';

const askedIn = {
  kind: 'channel',
  projectSlug: 'island',
  channelId: 'general',
  messageId: 'question',
} as const;
const row = (
  id: string,
  lifecycleLabel: HomeWorkItem['lifecycleLabel'] = 'Completed',
): HomeWorkItem => ({
  id,
  conversationId: id,
  orchestrationThreadId: id,
  kind: 'orchestration',
  kindLabel: 'Conversation',
  title: id,
  projectLabel: 'Island guide',
  agentLabel: 'Scout',
  modelLabel: 'Model not reported',
  updatedAt: 0,
  lifecycleLabel,
});
const listed = (
  items: HomeWorkItem[],
  facts: Record<string, WorkFacts>,
  placed?: (item: HomeWorkItem) => boolean,
) =>
  withoutChatsAskedElsewhere(items, new Map(Object.entries(facts)), placed).map(
    ({ id }) => id,
  );

test('the field comes from the chat’s own Session, so a chat of the person’s own is never left out', () => {
  const items = [row('own'), row('asked')];
  const facts = buildWorkFacts({
    items,
    sessions: [
      { threadId: 'own' },
      { threadId: 'asked', askedIn },
    ] as OrchestrationSessionSummary[],
  });
  expect(withoutChatsAskedElsewhere(items, facts)).toEqual([items[0]]);
});

test('a list without such a chat is handed back as it is', () => {
  const items = [row('own')];
  expect(withoutChatsAskedElsewhere(items, new Map())).toBe(items);
  expect(withoutChatsAskedElsewhere(items, undefined)).toBe(items);
});

test('it has its row while it needs the person', () => {
  const only = (facts: WorkFacts, item = row('asked')) =>
    listed([item], { asked: { askedIn, ...facts } });
  expect(only({ openRequests: 1 })).toEqual(['asked']);
  expect(only({ openRequests: 0 })).toEqual([]);
  // The bell has not answered yet: the chat's own state stands.
  const waiting = row('asked', 'Needs attention');
  expect(only({}, waiting)).toEqual(['asked']);
  expect(only({ openRequests: 0 }, waiting)).toEqual([]);
  // The person wrote in it; Station does not know it yet.
  expect(only({ openRequests: 0, attention: 'queued' }, waiting)).toEqual([
    'asked',
  ]);
  expect(
    only({
      unconfirmedDelivery: [
        { chatSessionId: 'asked', clientTurnId: 'turn', createdAt: 0 },
      ],
    }),
  ).toEqual(['asked']);
});

test('the helpers it started go and stay with it', () => {
  const items = [row('own'), row('asked'), row('helper')];
  const facts = { asked: { askedIn }, helper: { runRootId: 'asked' } };
  expect(listed(items, facts)).toEqual(['own']);
  expect(
    listed(items, {
      ...facts,
      helper: { runRootId: 'asked', openRequests: 1 },
    }),
  ).toEqual(['own', 'asked', 'helper']);
});

test('where the person placed it themselves, it stays', () => {
  expect(
    listed(
      [row('asked'), row('other')],
      { asked: { askedIn }, other: { askedIn } },
      ({ id }) => id === 'asked',
    ),
  ).toEqual(['asked']);
});
