/**
 * Whose a chat is when it went on in another Session: every Session that names
 * an owner is asked, as reading does (`canUserReadConversation`).
 */
import { afterEach, expect, test } from 'vitest';
import { registerOperatorOwnerSource } from '../../identity/operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { ruleChatRefusal } from '../owners-chat.js';

const OWNER = LOCAL_OPERATOR_PRINCIPAL_ID;
const PHONE = 'human:device:phone';
const MIRA = 'human:tailscale-serve:mira@example.test';
const ASKED = 'human:tailscale-serve:nobody-said-yet@example.test';

afterEach(() => registerOperatorOwnerSource(undefined));

/** A chat with one Session per owner given, first to newest. */
function refusal(...owners: (string | undefined)[]) {
  registerOperatorOwnerSource({
    isOperatorOwned: (id) => id === PHONE,
    isOpen: (id) => id === ASKED,
    operatorOwnedIds: () => [OWNER, PHONE],
  });
  const chat = 'session-0';
  const sessions = owners.map((_, index) => ({
    conversationId: chat,
    sessionId: `session-${index}`,
    ordinal: index,
    createdAt: '2026-12-27T00:00:00.000Z',
  }));
  return ruleChatRefusal(
    {
      orchestration: {
        currentConversationSessionId: () => sessions.at(-1)!.sessionId,
        sessionRecordedOwnerId: (id) => owners[Number(id.split('-')[1])],
      },
      eventStore: {
        conversationForSession: (id) =>
          sessions.find(({ sessionId }) => sessionId === id),
        conversationSessions: () => sessions,
      },
    },
    chat,
  );
}

test.each<[string, (string | undefined)[], ReturnType<typeof refusal>]>([
  ['the owner’s only Session', [OWNER], undefined],
  ['the owner’s, gone on in another of theirs', [OWNER, OWNER], undefined],
  ['begun on the owner’s own phone', [PHONE, OWNER], undefined],
  ['an old Session that names nobody', [undefined, OWNER], undefined],
  [
    'begun by somebody else, gone on by the owner',
    [MIRA, OWNER],
    'chat-not-owners',
  ],
  ['somebody else in the middle', [OWNER, MIRA, OWNER], 'chat-not-owners'],
  ['gone on by somebody else', [OWNER, MIRA], 'chat-not-owners'],
  ['begun by a sign-in nobody has answered', [ASKED, OWNER], 'chat-unknown'],
  [
    'an open answer beside somebody else',
    [ASKED, MIRA, OWNER],
    'chat-not-owners',
  ],
  [
    'gone on by a sign-in nobody has answered, begun by somebody else',
    [MIRA, ASKED],
    'chat-not-owners',
  ],
  ['a new Session that names no owner yet', [OWNER, undefined], 'chat-unknown'],
])('%s', (_what, owners, expected) => {
  expect(refusal(...owners)).toBe(expected);
});
