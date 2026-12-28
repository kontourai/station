import { describe, expect, test } from 'vitest';
import type { ChatOfNumberAnswer } from '../../../services/identity/chat-of-number.js';
import { registerOperatorOwnerSource } from '../../../services/identity/operator-owner.js';
import { createChatConversationWriteAccess } from '../chat-conversation-write-access.js';

const OPERATOR = 'human:local:operator';
const MEMBER = 'human:tailscale-serve:member@example.test';

function access(options: {
  sessions?: Record<string, 'allowed' | 'refused'>;
  stored?: Record<string, string>;
  /** What the rule for a chat's number says (`chat-of-number.ts`). */
  numbers?: (conversationId: string, callerId: string) => ChatOfNumberAnswer;
  storedDelayMs?: number;
}) {
  const callers = new Map<Request, string | undefined>();
  const internal = new Set<Request>();
  const write = createChatConversationWriteAccess({
    isStationItself: (request) => internal.has(request),
    callerId: (request) => callers.get(request),
    sessionAccess: (conversationId) =>
      options.sessions?.[conversationId] ?? 'unused',
    chatOfNumber: async (conversationId, callerId) => {
      if (options.storedDelayMs)
        await new Promise((resolve) =>
          setTimeout(resolve, options.storedDelayMs),
        );
      const owner = options.stored?.[conversationId];
      return owner !== undefined && owner !== callerId
        ? 'no'
        : (options.numbers?.(conversationId, callerId) ?? 'yes');
    },
  });
  const as = (callerId: string | undefined, isInternal = false) => {
    const request = new Request('http://station.test/api/agents/a/chat', {
      method: 'POST',
    });
    callers.set(request, callerId);
    if (isInternal) internal.add(request);
    return (conversationId: string) => write({ request, conversationId });
  };
  return { as };
}

describe('who may write under a conversation id a caller names', () => {
  test('a chat Station knows follows the change rule', async () => {
    const { as } = access({
      sessions: { 'owner-chat': 'allowed', 'someone-elses': 'refused' },
    });
    expect(await as(MEMBER)('owner-chat')).toBe(true);
    expect(await as(MEMBER)('someone-elses')).toBe(false);
  });

  test('an agent’s stored conversation, only by its owner', async () => {
    const { as } = access({ stored: { 'stored-chat': OPERATOR } });
    expect(await as(OPERATOR)('stored-chat')).toBe(true);
    expect(await as(MEMBER)('stored-chat')).toBe(false);
  });

  test('what is left of a damaged chat goes by the rule for a chat’s number', async () => {
    const { as } = access({
      numbers: (_id, callerId) =>
        callerId === OPERATOR ? { unclear: ['its-file'] } : 'no',
    });
    expect(await as(MEMBER)('damaged')).toBe(false);
    expect(await as(OPERATOR)('damaged')).toEqual({ unclear: ['its-file'] });
    // Neither holds the number for its caller.
    const mayGoOn = access({
      numbers: (_id, callerId) => (callerId === MEMBER ? 'yes' : 'no'),
    });
    expect(await mayGoOn.as(OPERATOR)('damaged')).toBe(false);
    expect(await mayGoOn.as(MEMBER)('damaged')).toBe(true);
  });

  test('a new id is one id in upper and lower case', async () => {
    const { as } = access({});
    expect(await as(MEMBER)('Brand-New')).toBe(true);
    expect(await as(OPERATOR)('brand-new')).toBe(false);
  });

  test('a new id belongs to the first caller; the same caller may go on', async () => {
    const { as } = access({});
    expect(await as(MEMBER)('brand-new')).toBe(true);
    expect(await as(MEMBER)('brand-new')).toBe(true);
    expect(await as(OPERATOR)('brand-new')).toBe(false);
  });

  test('the owner under another ID of theirs is the same caller', async () => {
    const OWNERS_LOGIN = 'human:tailscale-serve:owner@example.test';
    registerOperatorOwnerSource({
      isOperatorOwned: (id) => id === OWNERS_LOGIN,
      operatorOwnedIds: () => [OPERATOR, OWNERS_LOGIN],
    });
    try {
      const { as } = access({});
      expect(await as(OPERATOR)('brand-new')).toBe(true);
      expect(await as(OWNERS_LOGIN)('brand-new')).toBe(true);
      expect(await as(MEMBER)('brand-new')).toBe(false);
    } finally {
      registerOperatorOwnerSource(undefined);
    }
  });

  test('two callers racing for one new id: exactly one gets it', async () => {
    const { as } = access({ storedDelayMs: 5 });
    const answers = await Promise.all([
      as(MEMBER)('raced'),
      as(OPERATOR)('raced'),
    ]);
    expect(answers.filter(Boolean)).toHaveLength(1);
  });

  test('a caller who resolves to nobody writes under no id; Station itself writes as before', async () => {
    const { as } = access({ sessions: { 'someone-elses': 'refused' } });
    expect(await as(undefined)('anything')).toBe(false);
    expect(await as(undefined, true)('someone-elses')).toBe(true);
  });
});
