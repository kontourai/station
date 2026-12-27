import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import { expect, test } from 'vitest';
import type { OutboundDispatchTurn } from '../../../lib/outboundQueue';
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
      why: 'Not sent. Your text is kept here',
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

test('one that needs a provider first offers no Send now', () => {
  const [message] = unsentMessages([
    turn({ refusalCode: MODEL_PROVIDER_AMBIGUOUS_CODE }),
  ]);
  expect(message?.send).toBeUndefined();
  expect(message?.why).toMatch(/choose a provider/);
});
