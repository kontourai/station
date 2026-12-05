import { describe, expect, test } from 'vitest';
import type { ChatMessage, ChatSession } from '../../../types';
import { expandComposerMentions } from '../../chat/composer-mention-wire';
import { parseComposerSessionReferences } from '../../chat/composer-mentions';
import {
  isUnsentSideChat,
  latestSideChatSource,
  parentDraftWithSideChat,
  sideChatFollowUp,
} from '../sideChat';

const AUTHORITY = 'authority-1';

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
            stored({ model: 'scripted-echo' }),
          ],
        }),
      ),
    ).toEqual({
      turnId: '',
      agentSlug: 'assistant',
      sessionId: undefined,
      model: 'scripted-echo',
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

  test('a question is sent as the first message, and none leaves the composer empty', () => {
    expect(sideChatFollowUp("  what's this flag?  ")).toEqual({
      mode: 'regenerate',
      text: "what's this flag?",
      attachments: [],
    });
    // `edit` only fills the composer, and with nothing.
    expect(sideChatFollowUp('   ')).toEqual({
      mode: 'edit',
      text: '',
      attachments: [],
    });
  });
});

describe('an unsent side chat', () => {
  test('one that was opened and never sent in is unsent', () => {
    expect(isUnsentSideChat(chat({ orchestrationSessionStarted: false }))).toBe(
      true,
    );
  });

  test.each([
    ['a Session started', { orchestrationSessionStarted: true }],
    ['a send is on its way', { status: 'sending' }],
    ['a message is queued', { queuedMessages: ['later'] }],
    [
      'a message failed to send and is kept',
      { unsentMessages: [{ id: 'm1' }] },
    ],
    [
      'Station resolved it to a started conversation',
      { conversationOpenState: { status: 'resolved' } },
    ],
  ] as const)('one where %s is not', (_name, overrides) => {
    expect(isUnsentSideChat(chat(overrides as Partial<ChatSession>))).toBe(
      false,
    );
  });
});

describe('Add to chat', () => {
  const sideChat = {
    // A fork's real identity shape, with characters a link must encode.
    conversationId: 'conversation:fork:9f2c41aa07b3',
    title: 'Side chat: Parent chat',
    projectSlug: 'pulse',
  };
  const add = (parentDraft: string, authority: string | null = AUTHORITY) =>
    parentDraftWithSideChat({
      parentDraft,
      parentConversationId: 'conversation-1',
      sideChat,
      authority,
      isCurrent: () => true,
    });

  test('the parent draft keeps its text and gains one reference to the side chat', () => {
    const added = add('See what I found:');
    if (!('draft' in added)) throw new Error('refused');
    expect(added.draft.startsWith('See what I found: ')).toBe(true);
    expect(parseComposerSessionReferences(added.draft)).toMatchObject([
      {
        conversationId: sideChat.conversationId,
        label: sideChat.title,
        projectSlug: 'pulse',
        authority: AUTHORITY,
      },
    ]);
  });

  test('sent, that reference names the side chat by the id read_conversation takes', () => {
    const added = add('');
    if (!('draft' in added)) throw new Error('refused');
    const sent = expandComposerMentions(added.draft, null, AUTHORITY);
    expect(sent.error).toBeUndefined();
    // The link the agent sees, and the instruction that gives it the id.
    expect(sent.text).toContain(
      `session=${encodeURIComponent(sideChat.conversationId)})`,
    );
    expect(sent.text).toContain(
      `Referenced conversation id: ${JSON.stringify(sideChat.conversationId)}`,
    );
  });

  test('it is refused, with the reason, when it is already there or this Station access changed', () => {
    const once = add('');
    if (!('draft' in once)) throw new Error('refused');
    expect(add(once.draft)).toEqual({
      refused: 'This conversation is already referenced.',
    });
    expect(add('', null)).toHaveProperty('refused');
    expect(
      parentDraftWithSideChat({
        parentDraft: '',
        parentConversationId: 'conversation-1',
        sideChat,
        authority: AUTHORITY,
        isCurrent: () => false,
      }),
    ).toHaveProperty('refused');
  });
});
