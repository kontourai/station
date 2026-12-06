import type { ConversationForkProvenance } from '@kontourai/station-contracts/orchestration';
import { describe, expect, test } from 'vitest';
import { gateSideChatMarker } from '../side-chat-marker-gate.js';

const FORKED_AT = '2026-12-01T10:00:00.000Z';
const fork = (
  source: string,
  target: string,
  relation?: 'side-chat',
): ConversationForkProvenance => ({
  sourceConversationId: source,
  targetConversationId: target,
  targetAgent: 'assistant',
  forkedAt: FORKED_AT,
  branchPointTurnId: 'turn-1',
  continuation: 'replay-seed',
  ...(relation ? { relation } : {}),
});

describe('the side chat marker on fork provenance reads', () => {
  const facts = {
    forkedFrom: fork('parent', 'child', 'side-chat'),
    forkedTo: [fork('child', 'grandchild'), fork('child', 'side', 'side-chat')],
  };
  const store = {
    readConversationForkProvenance: () => facts,
    readConversationForkProvenanceBatch: (ids: readonly string[]) =>
      new Map(ids.map((id) => [id, facts])),
  };

  test('without the marker a side chat reads as an ordinary fork, in both directions and in both reads', () => {
    const gated = gateSideChatMarker(store, () => false);
    const point = gated.readConversationForkProvenance('child');
    const batch = gated
      .readConversationForkProvenanceBatch?.(['child'])
      ?.get('child');
    for (const read of [point, batch]) {
      expect(JSON.stringify(read)).not.toContain('relation');
      // Every other fact is kept: it is the ordinary fork's projection.
      expect(read?.forkedFrom).toEqual(fork('parent', 'child'));
      expect(read?.forkedTo).toEqual([
        fork('child', 'grandchild'),
        fork('child', 'side'),
      ]);
    }
  });

  test('with the marker on, both reads carry it beside the same facts', () => {
    const gated = gateSideChatMarker(store, () => true);
    expect(gated.readConversationForkProvenance('child')).toEqual(facts);
    expect(
      gated.readConversationForkProvenanceBatch?.(['child'])?.get('child'),
    ).toEqual(facts);
  });

  test('the choice is read at each call, and an ordinary fork is never changed', () => {
    let on = true;
    const gated = gateSideChatMarker(store, () => on);
    expect(
      JSON.stringify(gated.readConversationForkProvenance('child')),
    ).toContain('side-chat');
    on = false;
    expect(
      JSON.stringify(gated.readConversationForkProvenance('child')),
    ).not.toContain('side-chat');
    // An ordinary fork's facts pass through unchanged.
    const ordinary = { forkedTo: [fork('a', 'b')] };
    const plain = gateSideChatMarker(
      { readConversationForkProvenance: () => ordinary },
      () => false,
    );
    expect(plain.readConversationForkProvenance('a')).toEqual(ordinary);
  });

  test('a store with no batch read gets none', () => {
    const gated = gateSideChatMarker(
      { readConversationForkProvenance: () => facts },
      () => false,
    );
    expect(gated.readConversationForkProvenanceBatch).toBeUndefined();
  });
});
