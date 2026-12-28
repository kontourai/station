import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import { expect, test } from 'vitest';
import type { OutboundDispatchTurn } from '../../../lib/outboundQueue';
import { unsentChatsBeside } from '../unsent-here';
import { unsentMessages } from '../unsent-messages';

const turn = (extra: Partial<OutboundDispatchTurn>): OutboundDispatchTurn => ({
  clientTurnId: 'm1',
  sessionId: 's1',
  agentSlug: 'reviewer',
  content: 'Compare the two\n  price tables',
  createdAt: 1_000,
  attempts: 1,
  status: 'failed',
  ...extra,
});

test('a message Station never took can be sent again', () => {
  expect(unsentMessages([turn({ lastAttemptAt: 2_000 })])).toEqual([
    {
      id: 'm1',
      sessionId: 's1',
      text: 'Compare the two price tables',
      why: 'Not sent · only on this device',
      at: 2_000,
      send: 'retry',
    },
  ]);
});

test('one left behind by a closed window is sent only by the person', () => {
  expect(
    unsentMessages([turn({ status: 'pending', holderGone: true })])[0]?.send,
  ).toBe('held');
});

test.each<Partial<OutboundDispatchTurn>>([
  { status: 'may-have-started' },
  { status: 'invoking', awaitingLookup: true },
  { status: 'invoking', sendUnderWay: true },
  { status: 'accepted' },
  { status: 'pending' },
  { status: 'pending', heldHere: true },
])(
  'one that may have arrived or still goes by itself is not listed: %j',
  (extra) => {
    expect(unsentMessages([turn(extra)])).toEqual([]);
  },
);

test('one that needs a provider first offers no Send again', () => {
  const [message] = unsentMessages([
    turn({ refusalCode: MODEL_PROVIDER_AMBIGUOUS_CODE }),
  ]);
  expect(message?.send).toBeUndefined();
  expect(message?.why).toMatch(/choose a provider/);
});

test('a chat that counts already is not counted again for its message', () => {
  const messages = ['one', 'one', 'two'].flatMap((sessionId, index) =>
    unsentMessages([
      turn({ clientTurnId: `m${index}`, sessionId, conversationId: undefined }),
    ]),
  );
  const question = {
    id: 'needs_input:one',
    kind: 'needs_input',
    title: 'Which soup?',
    createdAt: '2026-12-08T12:00:00Z',
    updatedAt: '2026-12-08T12:00:00Z',
    sessionId: 'one',
    source: { threadId: 'one' },
    openHref: '/',
  } as AttentionItem;
  expect(unsentChatsBeside(messages)).toBe(2);
  expect(unsentChatsBeside(messages, [question])).toBe(1);
  // Put off, the question counts no more, so the message brings its chat back.
  expect(
    unsentChatsBeside(messages, [
      { ...question, snoozedUntil: '2100-01-01T00:00:00Z' },
    ]),
  ).toBe(2);
});
