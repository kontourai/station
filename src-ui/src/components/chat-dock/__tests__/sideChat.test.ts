import { describe, expect, test } from 'vitest';
import type { ChatMessage, ChatSession } from '../../../types';
import {
  latestSideChatSource,
  SIDE_CHAT_NEEDS_REPLY,
  sideChatMenuRow,
} from '../sideChat';

function chat(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'tab-1',
    conversationId: 'conversation-1',
    agentSlug: 'assistant',
    agentName: 'Assistant',
    title: 'Parent chat',
    messages: [],
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    status: 'idle',
    ...overrides,
  } as ChatSession;
}

const answer = (
  turnId: string,
  overrides: Partial<ChatMessage> = {},
): ChatMessage =>
  ({
    id: `answer-${turnId}`,
    role: 'assistant',
    content: 'Done.',
    turnId,
    answerEligible: true,
    agentSlug: 'assistant',
    sessionId: 'session-1',
    ...overrides,
  }) as ChatMessage;
const question = (turnId: string): ChatMessage =>
  ({
    id: `user-${turnId}`,
    role: 'user',
    content: 'Go on',
    turnId,
  }) as ChatMessage;

describe('where a side chat starts', () => {
  test('it starts from the newest completed turn, not the turn still running', () => {
    const source = latestSideChatSource(
      chat({
        messages: [
          question('turn-1'),
          answer('turn-1'),
          question('turn-2'),
          answer('turn-2'),
          question('turn-3'),
          // Still being written: not an answer a fork may keep.
          answer('turn-3', { answerEligible: false }),
        ],
      }),
    );
    expect(source).toMatchObject({
      turnId: 'turn-2',
      agentSlug: 'assistant',
      sessionId: 'session-1',
    });
  });

  test('a chat with no completed turn has nowhere to start from', () => {
    expect(latestSideChatSource(chat())).toBeNull();
    expect(
      latestSideChatSource(
        chat({
          messages: [
            question('turn-1'),
            answer('turn-1', { answerEligible: false }),
          ],
        }),
      ),
    ).toBeNull();
  });

  // A stored conversation (the built-in engine's) records no turn identities,
  // so none can be named: Station forks it at its latest completed turn.
  test('a chat whose replies carry no turn identity starts from its newest reply, with no turn named', () => {
    const stored = (overrides: Partial<ChatMessage> = {}): ChatMessage =>
      ({ role: 'assistant', content: 'Done.', ...overrides }) as ChatMessage;
    expect(
      latestSideChatSource(
        chat({
          messages: [
            { role: 'user', content: 'Add the flag' } as ChatMessage,
            stored({ model: 'model-a' }),
          ],
        }),
      ),
    ).toEqual({
      turnId: '',
      agentSlug: 'assistant',
      sessionId: undefined,
      model: 'model-a',
    });
    // Nothing answered yet, a notice, or a reply marked incomplete: no start.
    expect(
      latestSideChatSource(
        chat({
          messages: [
            { role: 'user', content: 'Add the flag' } as ChatMessage,
            stored({ ephemeral: true }),
            stored({ answerEligible: false }),
          ],
        }),
      ),
    ).toBeNull();
  });
});

describe('whether the composer menu offers Open a side chat', () => {
  const ready = {
    previewOn: true,
    canFork: true,
    relation: 'none' as 'none' | 'unknown' | 'side-chat',
    conversationId: 'conversation-1' as string | undefined,
    hasFinishedReply: true,
  };

  test('it is offered, and runs, for a chat a person can fork with a finished reply', () => {
    expect(sideChatMenuRow(ready)).toEqual({ offered: true });
  });

  test('it is not offered with the preview off', () => {
    expect(sideChatMenuRow({ ...ready, previewOn: false })).toEqual({
      offered: false,
    });
  });

  test('it is not offered for a chat the person cannot fork, as the menu offers no conversation action for it', () => {
    expect(sideChatMenuRow({ ...ready, canFork: false })).toEqual({
      offered: false,
    });
  });

  test('it is not offered inside a side chat: one is not asked of another', () => {
    expect(sideChatMenuRow({ ...ready, relation: 'side-chat' })).toEqual({
      offered: false,
    });
  });

  test('it is not offered while the chat is not yet known to be an ordinary chat', () => {
    expect(sideChatMenuRow({ ...ready, relation: 'unknown' })).toEqual({
      offered: false,
    });
  });

  test('it is shown disabled, with the reason, while there is nothing to fork from', () => {
    expect(sideChatMenuRow({ ...ready, hasFinishedReply: false })).toEqual({
      offered: true,
      disabledReason: SIDE_CHAT_NEEDS_REPLY,
    });
    expect(sideChatMenuRow({ ...ready, conversationId: undefined })).toEqual({
      offered: true,
      disabledReason: SIDE_CHAT_NEEDS_REPLY,
    });
  });
});
