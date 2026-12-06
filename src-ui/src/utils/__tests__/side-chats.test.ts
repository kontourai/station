import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import { describe, expect, test } from 'vitest';
import { partitionHomeWorkItems } from '../../views/home/home-lane-model';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { buildWorkFacts } from '../../views/home/work-facts';
import { sideChatParentId, withoutListedSideChats } from '../side-chats';

const FORKED_AT = '2026-12-01T10:00:00.000Z';

/** An inventory row as the server lists a fork: provenance on both ends. */
function row(
  id: string,
  forkedFrom?: { source: string; relation?: 'side-chat' },
): ConversationListItem {
  return {
    id,
    source: 'runtime',
    agentSlug: agentId('assistant'),
    title: id,
    createdAt: FORKED_AT,
    updatedAt: FORKED_AT,
    messageCount: 2,
    mutable: false,
    answerability: { answerable: true },
    forkProvenance: {
      forkedTo: [],
      ...(forkedFrom
        ? {
            forkedFrom: {
              sourceConversationId: forkedFrom.source,
              targetConversationId: id,
              targetAgent: 'assistant',
              forkedAt: FORKED_AT,
              ...(forkedFrom.relation ? { relation: forkedFrom.relation } : {}),
            },
          }
        : {}),
    },
  };
}

function item(id: string): HomeWorkItem {
  return {
    id,
    conversationId: id,
    kind: 'orchestration',
    kindLabel: 'Conversation',
    title: id,
    projectLabel: '',
    agentLabel: 'Assistant',
    modelLabel: '',
    updatedAt: Date.parse(FORKED_AT),
    // Finished long enough ago to be settled work, not a live turn.
    lifecycleLabel: 'Completed',
  };
}

describe('side chat rows', () => {
  test('only a fork the server marked is a side chat of its source', () => {
    expect(
      sideChatParentId(
        row('side', { source: 'parent', relation: 'side-chat' }),
      ),
    ).toBe('parent');
    // An ordinary fork, and a fork recorded before the marker existed.
    expect(sideChatParentId(row('fork', { source: 'parent' }))).toBeUndefined();
    expect(sideChatParentId(row('plain'))).toBeUndefined();
    expect(sideChatParentId(undefined)).toBeUndefined();
  });

  test('a list leaves out a side chat whose parent it also lists, and keeps one whose parent it does not', () => {
    const parent = row('parent');
    const side = row('side', { source: 'parent', relation: 'side-chat' });
    const fork = row('fork', { source: 'parent' });
    const orphan = row('orphan', { source: 'gone', relation: 'side-chat' });
    expect(
      withoutListedSideChats([side, parent, fork, orphan]).map((r) => r.id),
    ).toEqual(['parent', 'fork', 'orphan']);
  });
});

describe('side chats in Home and the Inbox', () => {
  const items = [item('parent'), item('side'), item('fork')];
  const inventoryById = new Map(
    [
      row('parent'),
      row('side', { source: 'parent', relation: 'side-chat' }),
      row('fork', { source: 'parent' }),
    ].map((entry) => [entry.id, entry]),
  );

  test('with the preview on a side chat is listed under its parent, and an ordinary fork is not', () => {
    const workFacts = buildWorkFacts({
      items,
      inventoryById,
      foldSideChats: true,
    });
    expect(workFacts.get('side')).toMatchObject({
      runRootId: 'parent',
      sideChat: true,
    });
    expect(workFacts.get('fork')?.runRootId).toBeUndefined();

    // The lanes the Inbox and Home render: the side chat is no row of its
    // own, and is reachable as its parent's member.
    const lanes = partitionHomeWorkItems({
      items,
      now: Date.parse(FORKED_AT) + 1000,
      snoozedUntil: new Map(),
      workFacts,
    });
    const rows = [
      ...lanes.needsYou,
      ...lanes.running,
      ...lanes.idle,
      ...lanes.recentlyFinished,
      ...lanes.settled,
    ].map((entry) => entry.id);
    expect(rows).toContain('parent');
    expect(rows).toContain('fork');
    expect(rows).not.toContain('side');
    expect(lanes.childrenById.get('parent')?.map((entry) => entry.id)).toEqual([
      'side',
    ]);
  });

  // Difference 4, said exactly: a group sits in the lane of its most urgent
  // member, as every group does. A running side chat brings its settled
  // parent's group into Running; nothing about the parent's own state changes.
  test('a side chat that is running brings its group into the Running lane, so its work is never hidden under a settled parent', () => {
    const live = [
      item('parent'),
      { ...item('side'), lifecycleLabel: 'Running' as const },
    ];
    const workFacts = buildWorkFacts({
      items: live,
      inventoryById,
      foldSideChats: true,
    });
    const settledAlone = partitionHomeWorkItems({
      items: [item('parent')],
      now: Date.parse(FORKED_AT) + 1000,
      snoozedUntil: new Map(),
      workFacts: buildWorkFacts({ items: [item('parent')] }),
    });
    expect(settledAlone.running).toEqual([]);
    const lanes = partitionHomeWorkItems({
      items: live,
      now: Date.parse(FORKED_AT) + 1000,
      snoozedUntil: new Map(),
      workFacts,
    });
    expect(lanes.running.map((entry) => entry.id)).toEqual(['parent']);
    expect(lanes.childrenById.get('parent')?.map((entry) => entry.id)).toEqual([
      'side',
    ]);
  });

  test('with the preview off a side chat is a row of its own, like any fork', () => {
    const workFacts = buildWorkFacts({ items, inventoryById });
    expect(workFacts.get('side')?.runRootId).toBeUndefined();
    expect(workFacts.get('side')?.sideChat).toBeUndefined();
    const lanes = partitionHomeWorkItems({
      items,
      now: Date.parse(FORKED_AT) + 1000,
      snoozedUntil: new Map(),
      workFacts,
    });
    expect(lanes.childrenById.size).toBe(0);
  });

  test('a side chat whose parent has no row here keeps its own row', () => {
    const workFacts = buildWorkFacts({
      items: [item('side')],
      inventoryById,
      foldSideChats: true,
    });
    expect(workFacts.get('side')?.runRootId).toBeUndefined();
  });
});
