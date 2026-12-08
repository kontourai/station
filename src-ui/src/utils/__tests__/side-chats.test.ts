import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import { describe, expect, test } from 'vitest';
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
