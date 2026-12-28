import { describe, expect, test } from 'vitest';
import { createChatConversationWriteAccess } from '../chat-conversation-write-access.js';

const OPERATOR = 'human:local:operator';
const MEMBER = 'human:tailscale-serve:member@example.test';

function access(options: {
  sessions?: Record<string, 'allowed' | 'refused'>;
  stored?: Record<string, string>;
  storedDelayMs?: number;
}) {
  const callers = new Map<Request, string | undefined>();
  const internal = new Set<Request>();
  const write = createChatConversationWriteAccess({
    isStationItself: (request) => internal.has(request),
    callerId: (request) => callers.get(request),
    sessionAccess: (conversationId) =>
      options.sessions?.[conversationId] ?? 'unused',
    storedOwner: async (_slug, conversationId) => {
      if (options.storedDelayMs)
        await new Promise((resolve) =>
          setTimeout(resolve, options.storedDelayMs),
        );
      return options.stored?.[conversationId];
    },
    mayWriteStored: (owner, callerId) => owner === callerId,
  });
  const as = (callerId: string | undefined, isInternal = false) => {
    const request = new Request('http://station.test/api/agents/a/chat', {
      method: 'POST',
    });
    callers.set(request, callerId);
    if (isInternal) internal.add(request);
    return (conversationId: string) =>
      write({ request, slug: 'a', conversationId });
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

  test('a new id belongs to the first caller; the same caller may go on', async () => {
    const { as } = access({});
    expect(await as(MEMBER)('brand-new')).toBe(true);
    expect(await as(MEMBER)('brand-new')).toBe(true);
    expect(await as(OPERATOR)('brand-new')).toBe(false);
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
