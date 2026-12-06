import { describe, expect, test } from 'vitest';
import { MAX_DRAFT_LENGTH } from '../../../contexts/chat-drafts-store';
import type { ChatMessage, ChatSession } from '../../../types';
import { expandComposerMentions } from '../../chat/composer-mention-wire';
import { parseComposerSessionReferences } from '../../chat/composer-mentions';
import {
  composerHoldsAttachments,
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

  test('the question is sent as the first message, and the line it was typed in is named for release', () => {
    expect(sideChatFollowUp("  what's this flag?  ")).toEqual({
      mode: 'regenerate',
      text: "what's this flag?",
      attachments: [],
    });
    // The chat and line it was typed in leave that draft once it is open.
    expect(
      sideChatFollowUp('why?', { chatId: 'tab-1', line: '/side why?' }),
    ).toMatchObject({
      releaseDraftOf: { chatId: 'tab-1', line: '/side why?' },
    });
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

describe('files or quotes in the composer', () => {
  test('staged files, unstaged files and quotes each count; an empty composer does not', () => {
    expect(composerHoldsAttachments(chat(), 0)).toBe(false);
    expect(
      composerHoldsAttachments(
        chat({ attachments: [{ id: 'f' } as never] }),
        0,
      ),
    ).toBe(true);
    expect(
      composerHoldsAttachments(
        { attachments: [], attachmentStages: [{ clientAttachmentId: 'f' }] },
        0,
      ),
    ).toBe(true);
    expect(composerHoldsAttachments(chat(), 1)).toBe(true);
  });
});

describe('Add to chat and the saved-draft limit', () => {
  const sideChat = {
    conversationId: 'conversation:fork:9f2c41aa07b3',
    title: 'Side chat',
    projectSlug: 'pulse',
  };
  const add = (parentDraft: string) =>
    parentDraftWithSideChat({
      parentDraft,
      parentConversationId: 'conversation-parent',
      sideChat,
      authority: AUTHORITY,
      isCurrent: () => true,
    });

  test('a draft that has room gains the reference', () => {
    expect(add('See this:')).toMatchObject({
      draft: expect.stringContaining('See this: '),
    });
  });

  test('a draft whose saved copy could not hold the reference is left as it is, with the reason', () => {
    // The saved draft cuts at 20,000 characters, which would cut the
    // reference and show it only until a reload.
    expect(add('x'.repeat(19_990))).toEqual({
      refused: 'No room in the draft',
    });
    expect(add('x'.repeat(MAX_DRAFT_LENGTH))).toEqual({
      refused: 'No room in the draft',
    });
  });
});
