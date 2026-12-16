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

type Options = { includeSideChats?: boolean } | undefined;

describe('the side chat marker on fork provenance reads', () => {
  const facts = {
    forkedFrom: fork('parent', 'child', 'side-chat'),
    forkedTo: [fork('child', 'grandchild'), fork('child', 'side', 'side-chat')],
  };
  /** A store that answers as the real one does: side chats only when asked for. */
  const answer = (options: Options) =>
    options?.includeSideChats === false
      ? {
          forkedFrom: undefined,
          forkedTo: [fork('child', 'grandchild')],
        }
      : facts;
  const asked: Options[] = [];
  const store = {
    readConversationForkProvenance: (_id: string, options?: Options) => {
      asked.push(options);
      return answer(options);
    },
    readConversationForkProvenanceBatch: (
      ids: readonly string[],
      options?: Options,
    ) => {
      asked.push(options);
      return new Map(ids.map((id) => [id, answer(options)]));
    },
  };

  test('with the preview off both reads ask the store to leave side chats out, so none is read and none is returned', () => {
    asked.length = 0;
    const gated = gateSideChatMarker(store, () => false);
    const point = gated.readConversationForkProvenance('child');
    const batch = gated
      .readConversationForkProvenanceBatch?.(['child'])
      ?.get('child');
    expect(asked).toEqual([
      { includeSideChats: false },
      { includeSideChats: false },
    ]);
    for (const read of [point, batch]) {
      expect(JSON.stringify(read)).not.toContain('side-chat');
      expect(read?.forkedTo).toEqual([fork('child', 'grandchild')]);
    }
  });

  test('with the preview on, both reads ask for side chats and carry the marker beside the same facts', () => {
    asked.length = 0;
    const gated = gateSideChatMarker(store, () => true);
    expect(gated.readConversationForkProvenance('child')).toEqual(facts);
    expect(
      gated.readConversationForkProvenanceBatch?.(['child'])?.get('child'),
    ).toEqual(facts);
    expect(asked).toEqual([
      { includeSideChats: true },
      { includeSideChats: true },
    ]);
  });

  test('a caller that asks for no side chats gets none, whatever the preview says', () => {
    asked.length = 0;
    const gated = gateSideChatMarker(store, () => true);
    gated.readConversationForkProvenance('child', { includeSideChats: false });
    gated.readConversationForkProvenanceBatch?.(['child'], {
      includeSideChats: false,
    });
    expect(asked).toEqual([
      { includeSideChats: false },
      { includeSideChats: false },
    ]);
  });

  test('the choice is read at each call', () => {
    let on = true;
    asked.length = 0;
    const gated = gateSideChatMarker(store, () => on);
    expect(
      JSON.stringify(gated.readConversationForkProvenance('child')),
    ).toContain('side-chat');
    on = false;
    expect(
      JSON.stringify(gated.readConversationForkProvenance('child')),
    ).not.toContain('side-chat');
    expect(asked).toEqual([
      { includeSideChats: true },
      { includeSideChats: false },
    ]);
  });

  test('a store with no batch read gets none', () => {
    const gated = gateSideChatMarker(
      { readConversationForkProvenance: () => facts },
      () => false,
    );
    expect(gated.readConversationForkProvenanceBatch).toBeUndefined();
  });
});
